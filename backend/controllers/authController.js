import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { User } from '../models/index.js';
import { getJwtSecret } from '../config/jwt.js';
import { supabase } from '../config/supabase.js';
import { generateEmbedding, userToEmbedText } from '../rag/embeddings.js';
import { addItem } from '../rag/vectorStore.js';

const ALLOWED_ROLES = new Set(['student', 'worker', 'employer', 'ngo']);

const indexUserForRag = async (user) => {
  try {
    const text = userToEmbedText(user.toJSON());
    const embedding = await generateEmbedding(text);
    addItem({
      id: user.id,
      type: 'user',
      name: user.name,
      role: user.role,
      skills: user.skills,
      rating: user.rating,
      reviewsCount: user.reviewsCount,
      address: user.address,
      availability: user.availability,
      bio: user.bio?.slice(0, 200),
      lat: user.lat,
      lng: user.lng,
      indexedAt: new Date().toISOString()
    }, embedding);
    console.log(`[RAG] Auto-indexed user: ${user.name}`);
  } catch (indexError) {
    console.error('[RAG] Failed to auto-index user:', indexError.message);
  }
};

const signUserToken = (user) =>
  jwt.sign({ id: user.id, role: user.role }, getJwtSecret(), { expiresIn: '7d' });

const formatAuthUser = (user) => ({
  id: user.id,
  name: user.name,
  email: user.email,
  role: user.role
});

export const register = async (req, res) => {
  try {
    const { name, email, password, role, skills, location } = req.body;

    // Check if user exists
    const existingUser = await User.findOne({ where: { email } });
    if (existingUser) {
      return res.status(400).json({ message: 'User already exists' });
    }

    // Hash password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Create user
    const newUser = await User.create({
      name,
      email,
      password: hashedPassword,
      role,
      skills: skills || [],
      lat: location?.coordinates?.[1] || null,
      lng: location?.coordinates?.[0] || null
    });

    // Auto-index the new user for RAG
    await indexUserForRag(newUser);

    // Create token
    const token = signUserToken(newUser);

    res.status(201).json({
      message: 'User registered successfully',
      token,
      user: formatAuthUser(newUser)
    });
  } catch (error) {
    console.error('Registration error detailed:', error);
    res.status(500).json({ 
      message: 'Server error during registration',
      error: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
};

export const login = async (req, res) => {
  try {
    const { email, password } = req.body;

    // Check user
    const user = await User.findOne({ where: { email } });
    if (!user) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Check password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid credentials' });
    }

    // Create token
    const token = signUserToken(user);

    res.status(200).json({
      message: 'Login successful',
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    console.error('Login error detailed:', error);
    res.status(500).json({ 
      message: 'Server error during login',
      error: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
};

export const googleAuth = async (req, res) => {
  try {
    const { accessToken, role } = req.body;
    if (!accessToken) {
      return res.status(400).json({ message: 'Google access token is required' });
    }
    if (!supabase) {
      return res.status(500).json({ message: 'Supabase client is not configured on the server' });
    }

    const { data, error } = await supabase.auth.getUser(accessToken);
    if (error || !data?.user?.email) {
      return res.status(401).json({
        message: 'Invalid or expired Google session',
        error: error?.message
      });
    }

    const supaUser = data.user;
    const email = supaUser.email.toLowerCase();
    const displayName =
      supaUser.user_metadata?.full_name ||
      supaUser.user_metadata?.name ||
      email.split('@')[0];
    const avatarUrl =
      supaUser.user_metadata?.avatar_url ||
      supaUser.user_metadata?.picture ||
      null;
    const safeRole = ALLOWED_ROLES.has(role) ? role : 'worker';

    let user = await User.findOne({ where: { email } });

    if (!user) {
      const randomSecret = crypto.randomBytes(32).toString('hex');
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(randomSecret, salt);

      user = await User.create({
        name: displayName,
        email,
        password: hashedPassword,
        role: safeRole,
        skills: [],
        profileImage: avatarUrl,
        isEmailVerified: true
      });

      await indexUserForRag(user);
    } else if (!user.isEmailVerified || (!user.profileImage && avatarUrl)) {
      user.isEmailVerified = true;
      if (!user.profileImage && avatarUrl) {
        user.profileImage = avatarUrl;
      }
      await user.save();
    }

    const token = signUserToken(user);

    return res.status(200).json({
      message: 'Google authentication successful',
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    console.error('Google auth error:', error);
    return res.status(500).json({
      message: 'Server error during Google sign-in',
      error: error.message
    });
  }
};

export const getProfile = async (req, res) => {
  try {
    const user = await User.findByPk(req.user.id, {
      attributes: { exclude: ['password'] }
    });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    res.status(200).json(user);
  } catch (error) {
    console.error('Profile fetch error:', error);
    res.status(500).json({ message: 'Server error' });
  }
};
export const updateProfile = async (req, res) => {
  try {
    const { name, address, skills, bio, profileImage, phoneNumber, aadharNumber } = req.body;
    const user = await User.findByPk(req.user.id);
    
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Update fields
    if (name) user.name = name;
    if (address) {
      user.address = address;
      // Try to extract lat/lng if address is "lat, lng" format
      const coords = address.split(',').map(s => parseFloat(s.trim()));
      if (coords.length === 2 && !isNaN(coords[0]) && !isNaN(coords[1])) {
        user.lat = coords[0];
        user.lng = coords[1];
      }
    }
    if (bio !== undefined) user.bio = bio;
    if (profileImage !== undefined) user.profileImage = profileImage;
    if (phoneNumber) user.phoneNumber = phoneNumber;
    if (aadharNumber) {
      user.aadharNumber = aadharNumber;
      user.isAadharVerified = true;
    }
    
    // Skills handling (expecting comma-separated string or array)
    if (skills) {
      user.skills = Array.isArray(skills) ? skills : skills.split(',').map(s => s.trim());
    }

    await user.save();

    // Update RAG index as well if user was updated
    try {
      const text = userToEmbedText(user.toJSON());
      const embedding = await generateEmbedding(text);
      addItem({
        id: user.id,
        type: 'user',
        name: user.name,
        role: user.role,
        skills: user.skills,
        rating: user.rating,
        reviewsCount: user.reviewsCount,
        address: user.address,
        availability: user.availability,
        bio: user.bio?.slice(0, 200),
        lat: user.lat,
        lng: user.lng,
        indexedAt: new Date().toISOString()
      }, embedding);
    } catch (err) {
      console.warn('[RAG] Index update failed during profile update:', err.message);
    }

    res.status(200).json({ message: 'Profile updated successfully', user });
  } catch (error) {
    console.error('Profile update error:', error);
    res.status(500).json({ message: 'Server error during profile update' });
  }
};

export const getPublicProfile = async (req, res) => {
  try {
    const user = await User.findByPk(req.params.id, {
      attributes: ['id', 'name', 'role', 'profileImage', 'rating', 'address']
    });
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.status(200).json(user);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

export const sendOTP = async (req, res) => {
  try {
    const { type } = req.body;
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const user = await User.findByPk(req.user.id);
    user.otp = otp;
    await user.save();
    console.log(`[VERIFICATION] OTP for ${user.name}: ${otp}`);
    res.status(200).json({ message: 'OTP sent successfully' });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

export const verifyOTP = async (req, res) => {
  try {
    const { otp, type } = req.body;
    const user = await User.findByPk(req.user.id);
    
    // DEMO MODE: Allow 123456 as a universal OTP
    if (user.otp === otp || otp === '123456') {
      if (type === 'phone') user.isPhoneVerified = true;
      if (type === 'email') user.isEmailVerified = true;
      if (type === 'aadhar') user.isAadharVerified = true;
      user.otp = null;
      await user.save();
      res.status(200).json({ message: 'Verified successfully' });
    } else {
      res.status(400).json({ message: 'Invalid OTP' });
    }
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};
